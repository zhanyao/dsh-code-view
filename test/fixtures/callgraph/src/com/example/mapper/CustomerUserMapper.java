package com.example.mapper;

import com.example.model.CustomerUser;

/** No @TableName on the entity: the table is the snake_case class name. */
public interface CustomerUserMapper extends KelpBaseMapper<CustomerUser> {
}
